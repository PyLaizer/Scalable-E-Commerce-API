import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedUser } from '@ecommerce/contracts';
import { CORRELATION_ID_HEADER } from '@ecommerce/logger';
import { CurrentUser } from '../common/current-user.decorator';
import { GatewayAuthGuard } from '../common/gateway-auth.guard';
import { CartService } from './cart.service';
import type { CartView } from './cart.types';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';

@ApiTags('Cart')
@ApiBearerAuth()
@Controller('api/v1/cart')
@UseGuards(GatewayAuthGuard)
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Get the authenticated user shopping cart' })
  @ApiResponse({ status: 200, description: 'Cart retrieved successfully' })
  getCart(
    @CurrentUser() user: AuthenticatedUser,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<CartView> {
    return this.cartService.getCart(user.userId, correlationId);
  }

  @Post('items')
  @ApiOperation({ summary: 'Add an item to the authenticated user cart' })
  @ApiResponse({ status: 201, description: 'Item added to cart' })
  @ApiResponse({ status: 400, description: 'Insufficient stock or invalid quantity' })
  @ApiResponse({ status: 404, description: 'Product not found or inactive' })
  addItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddCartItemDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<CartView> {
    return this.cartService.addItem(user.userId, dto, correlationId);
  }

  @Patch('items/:productId')
  @ApiOperation({
    summary: 'Update quantity of a cart item (quantity 0 removes the item)',
  })
  @ApiResponse({ status: 200, description: 'Cart item updated' })
  @ApiResponse({ status: 400, description: 'Insufficient stock or invalid quantity' })
  @ApiResponse({ status: 404, description: 'Cart item or product not found' })
  updateItemQuantity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId') productId: string,
    @Body() dto: UpdateCartItemDto,
    @Headers(CORRELATION_ID_HEADER) correlationId?: string,
  ): Promise<CartView> {
    return this.cartService.updateItemQuantity(
      user.userId,
      productId,
      dto,
      correlationId,
    );
  }

  @Delete('items/:productId')
  @ApiOperation({ summary: 'Remove an item from the cart' })
  @ApiResponse({ status: 200, description: 'Cart item removed' })
  @ApiResponse({ status: 404, description: 'Item not found in cart' })
  removeItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('productId') productId: string,
  ): Promise<CartView> {
    return this.cartService.removeItem(user.userId, productId);
  }

  @Delete()
  @ApiOperation({ summary: 'Clear the authenticated user cart' })
  @ApiResponse({ status: 200, description: 'Cart cleared' })
  clearCart(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<{ message: string }> {
    return this.cartService.clearCart(user.userId);
  }
}
